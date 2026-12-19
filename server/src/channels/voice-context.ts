/**
 * Stato di una chiamata: call_control_id -> contesto (outbox, variabili, risposta, durata).
 * Persistito in idempotency_keys (scadenza 6 ore) per non dipendere dalla memoria del processo.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../db/client";

export interface VoiceContext {
  outboxId?: string;
  /** Chiamata in ingresso durante la manutenzione dei gestori (Trello #130): si dice il testo fisso e si chiude, senza assistente. */
  maintenance?: boolean;
  /** Servizio del gestore scaduto (Trello #115): come la manutenzione, testo fisso e si chiude. */
  expired?: boolean;
  kind?: string;
  variables?: Record<string, string>;
  direction?: "incoming" | "outgoing";
  answeredAt?: string;
  /** Chiamante riconosciuto come gestore (chiamate in ingresso). */
  gestoreUserId?: string | null;
  /** Strutture del chiamante: i tool risolvono i campi solo qui dentro. */
  structureIds?: string[];
  /** Operazione della chiamata (docs/07): i tool girano dentro questa. */
  operationId?: string;
  operationType?: string;
  /** Numero E.164 dell'altro capo della chiamata (chiamante o chiamato): serve a liberare la linea occupata. */
  peerPhone?: string;
  /** Riaggancio di sicurezza (Trello #68): il job `outcome` non chiude prima di questo istante. */
  hangupNotBefore?: string;
  /** Impostato da `call.hangup`: la chiamata è finita, i job di riaggancio non fanno nulla. */
  endedAt?: string;
  /** Variabili dinamiche complete (con `call_token` e `today`), calcolate una volta: le usano sia `ai_assistant_start` sia `/init`. */
  assistantVariables?: Record<string, string>;
  /** L'assistente non è partito e la chiamata l'abbiamo chiusa noi: l'esito è «senza risposta». */
  startFailed?: boolean;
  /** Domande «impedisce di giocare?» già fatte dal tool report-conflict: alla seconda senza risposta si scrive un avviso. */
  blockingAsks?: number;
  /** Chiamata in ingresso (Trello #101): la prenotazione trovata da find-booking, su cui report-conflict può agire dopo il sì del gestore. */
  pendingBookingId?: string | null;
  /** Quando è stata scelta: oltre 10 minuti la selezione non vale più. */
  pendingBookingAt?: string | null;
  /** Ultima prenotazione su cui report-conflict ha scritto in ingresso: una ripetizione entro 2 minuti ripassa dal dominio (idempotente). */
  lastReportedBookingId?: string | null;
  lastReportedAt?: string | null;
  /**
   * Prenotazioni da sovrascrivere elencate al gestore (Trello #103): la chiave dei dati chiesti, il codice dell'elenco e quante erano.
   * `confirm` / `skip_booked` valgono solo se la chiamata porta la stessa chiave entro 10 minuti.
   */
  pendingOverwrite?: { key: string; token: string; at: string; bookings?: number; reason?: "closure" | "other" | "maintenance"; note?: string } | null;
  /** Come `pendingOverwrite`, ma per `answer-pending-check` (Trello #136): la domanda aperta di un'altra verifica, separata da quella della chiamata. */
  pendingCheckOverwrite?: { key: string; token: string; at: string; bookings?: number; reason?: "closure" | "other" | "maintenance"; note?: string } | null;
  /** `release-events` (Trello #136): la voce scelta e proposta al gestore; `confirm: true` vale con gli stessi dati entro 10 minuti. */
  pendingRelease?: { key: string; at: string } | null;
  /** `structure-notice` (Trello #136): l'avviso proposto (o da togliere), con la chiave dei dati. */
  pendingNotice?: { key: string; at: string; noticeId?: string } | null;
  /** `request-move` (Trello #136): la richiesta proposta, con la chiave dei dati. */
  pendingMove?: { key: string; at: string } | null;
  /** `open-slots` ricorrente (Trello #136): la domanda aperta, con la chiave dei dati. */
  pendingRecurring?: { key: string; at: string } | null;
  /** `find-booking` e' stato chiamato in questa chiamata: da qui in poi l'avviso della chiamata non e' piu una prenotazione di ripiego. */
  findBookingUsedAt?: string | null;
  /** `answer-pending-check` (Trello #136): la risposta ripetuta al gestore («Confermi?»), con la chiave di verifica, disponibilita' e dati; `confirm: true` vale con gli stessi dati entro 10 minuti. */
  pendingCheckAnswer?: { key: string; at: string } | null;
  /** Richiesta di spostamento del giocatore per cui il gestore ha sentito «Accetto lo spostamento?» (Trello #136): `confirm: true` vale per la stessa richiesta entro 10 minuti. */
  pendingMoveAnswer?: { requestId: string; at: string } | null;
  /** Motore `elevenlabs` (Trello #98): id della conversazione ElevenLabs, scritto da `/webhooks/elevenlabs/init` (log e correlazione col post-chiamata). */
  elevenConversationId?: string;
}

const ctxKey = (callControlId: string) => `voice-ctx:${callControlId}`;
const TTL_MS = 6 * 3600_000;

export async function getVoiceContext(callControlId: string): Promise<VoiceContext | null> {
  const [row] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, ctxKey(callControlId))).limit(1);
  return (row?.response as VoiceContext | undefined) ?? null;
}

/** Unisce `patch` al contesto esistente (crea se manca). */
export async function setVoiceContext(callControlId: string, patch: VoiceContext): Promise<void> {
  // merge atomico in Postgres: due webhook concorrenti (es. /init e call.answered) non si cancellano a vicenda i campi
  await db
    .insert(schema.idempotencyKeys)
    .values({ key: ctxKey(callControlId), scope: "voice", response: patch, expiresAt: new Date(Date.now() + TTL_MS) })
    .onConflictDoUpdate({ target: schema.idempotencyKeys.key, set: { response: sql`coalesce(${schema.idempotencyKeys.response}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` } });
}

/** Dopo la fine della chiamata i tool si accettano ancora per questo tempo (richieste partite durante il riaggancio); poi il token non vale piu'. */
export const TOOL_AFTER_END_MS = 60_000;
export function isCallOver(ctx: VoiceContext | null, now = Date.now()): boolean {
  return !!ctx?.endedAt && now - Date.parse(ctx.endedAt) > TOOL_AFTER_END_MS;
}

/** Token del tool `record-structure-response`: una risposta sola per chiamata. */
export interface CallToken {
  callControlId: string;
  outboxId?: string;
  result: unknown | null;
}
const tokKey = (t: string) => `voice-token:${t}`;

export async function saveCallToken(token: string, v: CallToken): Promise<void> {
  await db
    .insert(schema.idempotencyKeys)
    .values({ key: tokKey(token), scope: "voice", response: v, expiresAt: new Date(Date.now() + TTL_MS) })
    .onConflictDoUpdate({ target: schema.idempotencyKeys.key, set: { response: v } });
}

export async function getCallToken(token: string): Promise<CallToken | null> {
  const [row] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, tokKey(token))).limit(1);
  if (!row || (row.expiresAt && row.expiresAt.getTime() < Date.now())) return null;
  return row.response as CallToken;
}

/**
 * Stores the call's result only if none is stored yet (atomic UPDATE ... WHERE result IS NULL).
 * False when another request already recorded it.
 */
export async function storeCallResult(token: string, result: unknown): Promise<boolean> {
  const r = await db.execute(
    sql`update idempotency_keys set response = jsonb_set(response, '{result}', ${JSON.stringify(result)}::jsonb)
        where key = ${tokKey(token)} and response->>'result' is null returning key`,
  );
  return r.rows.length > 0;
}

/** Replaces the stored result (a later, richer answer of the same call: the free interval said after the «no», Trello #99). */
export async function updateCallResult(token: string, result: unknown): Promise<void> {
  await db.execute(sql`update idempotency_keys set response = jsonb_set(response, '{result}', ${JSON.stringify(result)}::jsonb) where key = ${tokKey(token)}`);
}

/* ───────────────────────── Chiamate attive per numero ───────────────────────── */

/** Rete di sicurezza: la chiamata dell'assistente dura al massimo 180 s, l'hangup libera il numero prima. */
export const ACTIVE_CALL_TTL_MS = 15 * 60_000;
const activeKey = (phone: string) => `voice-active:${phone}`;

/** Segna `phone` come "in chiamata con noi" (una riga per numero, l'ultima chiamata vince). */
export async function markActiveCall(phone: string, callControlId: string): Promise<void> {
  const response = { callControlId };
  const expiresAt = new Date(Date.now() + ACTIVE_CALL_TTL_MS);
  await db
    .insert(schema.idempotencyKeys)
    .values({ key: activeKey(phone), scope: "voice", response, expiresAt })
    .onConflictDoUpdate({ target: schema.idempotencyKeys.key, set: { response, expiresAt } });
}

/** Libera il numero, ma solo se la riga appartiene ancora a questa chiamata. */
export async function clearActiveCall(phone: string, callControlId: string): Promise<void> {
  await db
    .delete(schema.idempotencyKeys)
    .where(and(eq(schema.idempotencyKeys.key, activeKey(phone)), sql`${schema.idempotencyKeys.response}->>'callControlId' = ${callControlId}`));
}

/** True se la riga `voice-active` di `phone` è di un'altra chiamata (la linea è passata a una chiamata nuova). */
export async function isLineHeldByOtherCall(phone: string, callControlId: string): Promise<boolean> {
  const [row] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, activeKey(phone))).limit(1);
  const holder = (row?.response as { callControlId?: string } | null)?.callControlId;
  return !!holder && holder !== callControlId;
}

export async function isOnActiveCall(phone: string, now: Date = new Date()): Promise<boolean> {
  const [row] = await db.select().from(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.key, activeKey(phone))).limit(1);
  return !!row && !!row.expiresAt && row.expiresAt.getTime() > now.getTime();
}
