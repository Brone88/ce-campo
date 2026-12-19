/**
 * Dispatcher dell'outbox (docs/04, 03 §4-5). Legge `notifications_outbox` (pending e dovute) con
 * FOR UPDATE SKIP LOCKED, risolve il canale, renderizza il template e invia dentro l'operazione
 * indicata da payload.operationId. Retry con backoff solo sugli errori tecnici.
 *
 * Rifiuto definitivo del provider (check.request / booking.notice / gestore.booking_cancelled su un canale messaggio): l'invio e' ritentato UNA volta
 * su ciascun canale messaggio restante dello stesso destinatario (WhatsApp -> Telegram -> Email), mai sul telefono;
 * l'esito e' tracciato con l'audit `notification.channel_fallback`. Non c'e' cascata per le risposte mancanti.
 *
 * Push prima (Trello #113): per `check.request` e `gestore.move_request` con canale principale WhatsApp/Telegram (riga senza canale forzato)
 * il messaggio e' il ripiego della push. Se un gestore e' raggiungibile (`pushReachable`) la riga si trattiene fino a
 * `createdAt + gestorePushAckSeconds` (`payload.pushHold`; la notizia in chat PWA si registra subito, una volta sola); se nel
 * frattempo un dispositivo o la pagina confermano (`payload.pushAckAt`) si chiude `sent`/`push_acked` senza invio, altrimenti
 * alla scadenza parte come sempre (dopo aver ricontrollato che verifica/richiesta siano ancora aperte). Con 0 secondi, o senza
 * dispositivi raggiungibili, parte subito. Audit `notification.push_wait` {outcome: acked|fallback}.
 *
 * Telefono (booking.notice / gestore.booking_cancelled / check.fallback_call / move.fallback_call): una sola linea per volta con lo stesso gestore. L'avviso di
 * prenotazione aspetta PHONE_NOTICE_MIN_DELAY_MS dalla creazione (il gestore e' ancora nella chiamata di verifica),
 * non parte se il numero e' gia' in chiamata con noi, e il limite di chiamate simultanee di Telnyx (90042) rimanda
 * la riga di `phoneBusyDeferSec` secondi (Admin → Impostazioni) senza consumare tentativi; oltre MAX_BUSY_DEFERRALS passa alla policy di richiamata (no_answer).
 *
 * Canale di partenza (D66): gli avvisi al giocatore su una ricerca o sulla sua prenotazione (player.booked, conflict...) vanno SOLO sul canale
 * da cui la ricerca e' partita (`operations.channel` dell'operazione `search`), se e' WhatsApp/Telegram e il link e' ancora attivo; altrimenti sul
 * principale. Cosi' la notizia finisce nella cronologia della chat giusta. Nessun doppione sul principale; gli avvisi di piano restano sul principale.
 *
 * Avvio: `startOutboxDispatcher()` (una riga in src/index.ts). I job del task 3 NON devono fare
 * un secondo polling dello stesso outbox.
 */
import { and, eq, lte, sql } from "drizzle-orm";
import { brand, env } from "../config/env";
import { db, schema } from "../db/client";
import type { NotificationKind } from "../domain/ports";
import { domainCommands } from "../domain/commands";
import { domainConfig } from "../domain/config";
import { runInOperation, type OperationContext } from "../metering";
import { sendMessage as telegramSend } from "../metering/providers/telegram";
import { sendEmail } from "../metering/providers/resend";
import { dialCall, sendWhatsAppButtons, sendWhatsAppTemplate, sendWhatsAppText } from "../metering/providers/telnyx";
import { ProviderError } from "../metering/providers/errors";
import { escapeHtml } from "../http/util";
import { planCopy } from "../agent/copy";
import { whatsappExcluded } from "../domain/plans";
import { sendPush } from "./push";
import { pushReachable } from "./push-ack";
import { waWindowOpen } from "./wa-window";
import { fallbackChannelsFor, resolvePreferredChannel, searchIdOfBooking, searchOriginChannel, type ResolvedChannel } from "../domain/channels";
import { nextCallTime, nextDefaultCallTime } from "../domain/phone";
import { publishCheckProgress } from "../domain/progress";
import { audit } from "../domain/tx";
import { disarmGestoreConfirmation, isRecordedNoticeKind, recordNotice } from "../agent/orchestrator";
import type { AgentChannel } from "../agent/state";
import { openOutboundSession } from "../agent/sessions";
import { closedLineOf, codeOf, placeOf, reasonLineOf, renderNotification, RETRY_OFFER_TEXT, emailTextOf, type WaTemplate } from "./templates";
import { isOnActiveCall, markActiveCall, setVoiceContext } from "./voice-context";
import { bindAssistantVariables, buildAssistantVariables } from "./voice-variables";

const { notificationsOutbox: outbox, operations } = schema;
type OutboxRow = typeof outbox.$inferSelect;

export const OUTBOX_MAX_ATTEMPTS = 5;
const LEASE_MS = 2 * 60_000;
const BACKOFF_BASE_MS = 30_000;

/** Un avviso di prenotazione al telefono non parte prima di cosi' tanto dalla creazione. */
export const PHONE_NOTICE_MIN_DELAY_MS = 120_000;
/** Rinvio quando il gestore e' gia' in chiamata con noi. */
export const ACTIVE_CALL_DEFER_MS = 60_000;
export const MAX_BUSY_DEFERRALS = 15;
/**
 * Attese massime di `processRow` su cio' che non e' l'invio stesso (push al giocatore; coda della chat del gestore, ferma durante un turno
 * lungo): il ciclo e' uno solo e sequenziale, oltre questo tempo il lavoro prosegue da solo e si passa alla riga dopo (Trello #155).
 */
export const dispatchWaits = { pushMs: 5_000, chatMs: 10_000 };
/** Codici Telnyx (confrontati come stringa) che significano "troppe chiamate", non un guasto. */
export const TELNYX_BUSY_CODES: ReadonlySet<string> = new Set(["90042"]);

/** Avvisi al gestore per cui WhatsApp/Telegram e' il ripiego della push (Trello #113). */
const PUSH_FIRST_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>(["check.request", "gestore.move_request"]);

/** Avvisi di uscita dal piano: partono su WhatsApp anche se il piano nuovo non lo comprende (poi non piu'). */
export const PLAN_EXIT_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>(["player.trial_ended", "player.subscription_ended"]);

export const backoffMs = (attempts: number) => BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1);

/** Corpo del push: la prima riga del testo; per l'avviso della struttura il messaggio stesso, tagliato come gli altri corpi. */
export function pushBodyOf(kind: NotificationKind, r: { title: string; text: string }, p: Record<string, unknown>): string {
  const note = kind === "player.booking_note" && typeof p.text === "string" ? p.text.replace(/\s+/g, " ").trim() : "";
  if (note) return Array.from(note).slice(0, 120).join("");
  if (kind === "player.conflict") {
    // il motivo è alla riga 2 del testo: nel corpo va con il codice; senza motivo, struttura e campo
    const reason = reasonLineOf(p);
    const body = [codeOf(p), reason || placeOf(p)].filter(Boolean).join(" · ");
    if (body) return Array.from(body).slice(0, 120).join("");
    return r.title;
  }
  // avvisi di piano: il corpo della push è una frase breve, non la prima riga del messaggio
  if (kind === "player.trial_ended") return planCopy().playerTrialEndedPush;
  if (kind === "gestore.trial_ending") return planCopy().gestoreTrialEnding("", typeof p.daysLeft === "number" ? p.daysLeft : 3).pushText;
  if (kind === "gestore.trial_expired") return planCopy().gestoreTrialExpired("").pushText;
  if (kind === "player.payment_failed") return planCopy().paymentFailedPlayer().pushText;
  if (kind === "gestore.payment_failed") return planCopy().paymentFailedGestore().pushText;
  if (kind === "player.subscription_ended") return planCopy().subEndedPlayer().pushText;
  if (kind === "gestore.subscription_ended") return planCopy().subEndedGestore().pushText;
  if (kind === "player.price_change" || kind === "gestore.price_change") {
    const c = planCopy();
    const args = [typeof p.date === "string" ? p.date : "", typeof p.oldPrice === "string" ? p.oldPrice : "", typeof p.newPrice === "string" ? p.newPrice : ""] as const;
    return (kind === "player.price_change" ? c.priceChangePlayer(...args) : c.priceChangeGestore(...args)).pushText;
  }
  // opzione persa per una chiusura: «Chiuso · motivo · struttura · campo», come per il problema di una prenotazione
  if (kind === "player.option_lost" && closedLineOf(p)) return Array.from([closedLineOf(p), placeOf(p)].filter(Boolean).join(" · ")).slice(0, 120).join("");
  return r.text.split("\n")[0] ?? r.title;
}

/** Ogni kind `player.*` dell'outbox: un kind nuovo senza destinazione fa fallire il typecheck. */
export type PlayerKind = Extract<NotificationKind, `player.${string}`>;

/** Dove porta il clic sulla Web Push del giocatore: la ricerca (`searchId` nel payload) o la prenotazione (colonna o payload). */
const PLAYER_PUSH_TARGET: Record<PlayerKind, "search" | "booking" | "plan"> = {
  "player.booked": "booking",
  "player.option_available": "search",
  "player.option_lost": "search",
  "player.search_exhausted": "search",
  "player.conflict": "booking",
  "player.booking_note": "booking",
  "player.move_request": "booking",
  "player.move_result": "booking",
  "player.trial_ended": "plan", // /account/piano
  "player.payment_failed": "plan",
  "player.subscription_ended": "plan",
  "player.price_change": "plan",
};

const PLAYER_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>(Object.keys(PLAYER_PUSH_TARGET) as PlayerKind[]);
/** I kind dell'outbox destinati al giocatore (per i test). */
export const PLAYER_KIND_LIST: readonly PlayerKind[] = Object.keys(PLAYER_PUSH_TARGET) as PlayerKind[];

/** Pagina aperta dal clic sulla push del giocatore; `/storico` se manca l'id (mai un link rotto). */
export function playerPushUrl(kind: PlayerKind, row: { bookingId?: string | null }, payload: Record<string, unknown>): string {
  const id = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : undefined);
  if (PLAYER_PUSH_TARGET[kind] === "plan") return "/account/piano";
  if (PLAYER_PUSH_TARGET[kind] === "search") {
    const searchId = id(payload.searchId);
    return searchId ? `/prenota/ricerca/${searchId}` : "/storico";
  }
  const bookingId = id(row.bookingId) ?? id(payload.bookingId);
  return bookingId ? `/storico/${bookingId}` : "/storico";
}

/** Attende `job` al massimo `ms`; non lancia mai (l'errore, anche tardivo, finisce nel log). */
async function waitAtMost(job: Promise<unknown>, ms: number, label: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    job.catch((e) => console.error(`[dispatcher] ${label} failed:`, (e as Error).message)),
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.warn(`[dispatcher] ${label}: still running after ${ms} ms, moving on`);
        resolve();
      }, ms);
    }),
  ]);
  clearTimeout(timer);
}

/** Scritture di avvisi in cronologia ancora in corso (non attese da `processRow`: un turno lungo non ferma il lotto). */
const pendingNotices = new Set<Promise<unknown>>();

/** Attende le scritture in cronologia degli avvisi avviate finora (per i test e per uno spegnimento ordinato). */
export async function flushNotices(): Promise<void> {
  while (pendingNotices.size > 0) await Promise.allSettled([...pendingNotices]);
}
/** Nome storico di `flushNotices` (gli avvisi in cronologia ora sono anche quelli del gestore). */
export const flushPlayerNotices = flushNotices;

/** Registra l'avviso nella cronologia di una chat del destinatario, senza attendere e senza inviare nulla. */
function recordInChat(row: OutboxRow, kind: NotificationKind, userId: string, deliveredOn: { channel: AgentChannel; externalKey?: string }, ctx: OperationContext | undefined, offerDelivered = true): Promise<unknown> | undefined {
  if (!isRecordedNoticeKind(kind)) return undefined;
  const job: Promise<unknown> = recordNotice({
    userId,
    role: PLAYER_KINDS.has(kind) ? "player" : "gestore",
    kind,
    // un'offerta di nuova ricerca che non e' partita (template a corpo fisso, finestra chiusa) non entra in cronologia e non arma il «sì» (D36)
    payload: offerDelivered ? renderPayload(row) : { ...renderPayload(row), retryOffer: false },
    bookingId: row.bookingId,
    ctx,
    deliveredOn,
    outboxId: row.id,
  })
    .catch((e) => console.error("[dispatcher] notice failed:", (e as Error).message))
    .finally(() => pendingNotices.delete(job));
  pendingNotices.add(job);
  return job;
}

/** Il canale su cui il messaggio è stato davvero consegnato ha una chat testuale (WhatsApp, Telegram): la sua cronologia riceve l'avviso. */
function recordDelivered(row: OutboxRow, kind: NotificationKind, userId: string | null, channel: ResolvedChannel, ctx: OperationContext | undefined, offerDelivered = true): Promise<unknown> | undefined {
  if (!userId || !channel.address || (channel.channel !== "whatsapp" && channel.channel !== "telegram")) return undefined;
  return recordInChat(row, kind, userId, { channel: channel.channel, externalKey: channel.address }, ctx, offerDelivered);
}

/** Prende un lotto di righe dovute e le "affitta" (nextAttemptAt in avanti) prima di inviare. */
export async function claimDue(limit = 10): Promise<OutboxRow[]> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.status, "pending"), lte(outbox.nextAttemptAt, new Date())))
      .orderBy(outbox.nextAttemptAt)
      .limit(limit)
      .for("update", { skipLocked: true });
    for (const r of rows) {
      await tx
        .update(outbox)
        .set({ attempts: r.attempts + 1, nextAttemptAt: new Date(Date.now() + LEASE_MS) })
        .where(eq(outbox.id, r.id));
    }
    return rows.map((r) => ({ ...r, attempts: r.attempts + 1 }));
  });
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/**
 * Operazione a cui attribuire l'invio: payload.operationId; se manca (accodata fuori da un contesto,
 * es. l'arbitraggio dopo il commit di una verifica) il commit della prenotazione, poi la ricerca.
 * Senza nessuna delle tre, recordUsage ricade su conversation_free.
 */
async function operationContextOf(payload: Record<string, unknown>, row: OutboxRow): Promise<OperationContext | undefined> {
  const id = str(payload.operationId);
  if (id) {
    const [op] = await db.select({ type: operations.type }).from(operations).where(eq(operations.id, id)).limit(1);
    if (op) return { operationId: id, type: op.type };
  }
  const bookingId = row.bookingId ?? str(payload.bookingId);
  if (bookingId) {
    const [op] = await db
      .select({ id: operations.id, type: operations.type })
      .from(operations)
      .where(and(eq(operations.bookingId, bookingId), eq(operations.type, "booking_commit")))
      .limit(1);
    if (op) return { operationId: op.id, type: op.type };
  }
  const searchId = str(payload.searchId);
  if (searchId) {
    const [op] = await db
      .select({ id: operations.id, type: operations.type })
      .from(operations)
      .where(and(eq(operations.searchId, searchId), eq(operations.type, "search")))
      .limit(1);
    if (op) return { operationId: op.id, type: op.type };
  }
  return undefined;
}

interface Outcome {
  status: "sent";
  providerRef?: string;
  note?: string;
  /** false: il template a corpo fisso e' partito senza l'offerta di nuova ricerca (finestra chiusa o offerta non recapitata). */
  offerDelivered?: boolean;
}

/** Nome del template Meta configurato per ciascuna chiave (letto a ogni invio); vuoto = messaggio di sessione. */
const WA_TEMPLATE_ENV: Record<WaTemplate["key"], () => string | undefined> = {
  check: () => env.TELNYX_WA_TEMPLATE_CHECK,
  notice: () => env.TELNYX_WA_TEMPLATE_NOTICE,
  booked: () => env.TELNYX_WA_TEMPLATE_BOOKED,
  option: () => env.TELNYX_WA_TEMPLATE_OPTION,
  optionAlternative: () => env.TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE,
  conflict: () => env.TELNYX_WA_TEMPLATE_CONFLICT,
  conflictCancelled: () => env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED,
  conflictCancelledRetry: () => env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY,
  exhausted: () => env.TELNYX_WA_TEMPLATE_EXHAUSTED,
  note: () => env.TELNYX_WA_TEMPLATE_BOOKING_NOTE,
  cancelled: () => env.TELNYX_WA_TEMPLATE_BOOKING_CANCELLED,
  moveRequest: () => env.TELNYX_WA_TEMPLATE_MOVE_REQUEST,
  moveRequestPlayer: () => env.TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER,
  moveRequestPlayerCancel: () => env.TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER_CANCEL,
  moveResult: () => env.TELNYX_WA_TEMPLATE_MOVE_RESULT,
  trialEnded: () => env.TELNYX_WA_TEMPLATE_TRIAL_ENDED,
};

/** Chiavi dei template approvati con bottoni quick reply: solo per queste i payload vanno inviati (un template senza bottoni li rifiuta). */
const KNOWN_BUTTON_KEYS = new Set<string>(["check", "notice", "option", "conflict", "exhausted", "conflictCancelledRetry", "moveRequest", "moveRequestPlayer", "moveRequestPlayerCancel"]);
const warnedKeys = new Set<string>();
const buttonKeys = (): Set<string> => {
  const keys = (env.TELNYX_WA_TEMPLATE_BUTTON_KEYS ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  for (const k of keys) {
    if (!KNOWN_BUTTON_KEYS.has(k) && !warnedKeys.has(k)) {
      warnedKeys.add(k);
      console.warn(`[dispatcher] TELNYX_WA_TEMPLATE_BUTTON_KEYS: chiave sconosciuta «${k}» (valide: ${[...KNOWN_BUTTON_KEYS].join(", ")})`);
    }
  }
  return new Set(keys);
};

/** Template rifiutato -> messaggio di sessione: i kind del giocatore (nessun altro canale) e l'avviso di annullamento al gestore. */
const FREEFORM_FALLBACK_KINDS = new Set<NotificationKind>([...PLAYER_KINDS, "gestore.booking_cancelled", "gestore.move_request", "gestore.move_result"]);

/** Kind che squillano sul canale telefono. `INFO_CALL_KINDS`: chiamata solo informativa, senza tool, con il ritardo minimo dell'avviso. */
const INFO_CALL_KINDS = new Set<NotificationKind>(["booking.notice", "gestore.booking_cancelled", "gestore.move_result"]);
const PHONE_CALL_KINDS = new Set<NotificationKind>(["check.fallback_call", "move.fallback_call", ...INFO_CALL_KINDS]);
/** Chiamate che restano dentro le fasce di chiamata della struttura: verifica, annullamento del giocatore e richiesta di spostamento (l'avviso di prenotazione no, come prima). */
const WINDOWED_CALL_KINDS = new Set<NotificationKind>(["check.fallback_call", "gestore.booking_cancelled", "gestore.move_result", "move.fallback_call"]);

/**
 * Oltre questo istante la chiamata non ha piu' senso: l'inizio della partita («annullata dal giocatore») o la scadenza della
 * richiesta di spostamento. `audit`: traccia della riga ritirata. null = nessun limite.
 */
function callCutoff(kind: NotificationKind, payload: Record<string, unknown>): { at: number; lastError: string; audit: { type: string; reason: string } } | null {
  const ms = (v: unknown) => Date.parse(String(v ?? ""));
  if (kind === "gestore.booking_cancelled" || kind === "gestore.move_result") {
    const at = ms(payload.startAt);
    const type = kind === "gestore.move_result" ? "booking.move_result.call.expired" : "booking.cancelled.call.expired";
    return Number.isFinite(at) ? { at, lastError: "expired_after_start", audit: { type, reason: "game_started" } } : null;
  }
  if (kind === "move.fallback_call") {
    const times = [payload.expiresAt, payload.startAt, payload.toStartAt].map(ms).filter(Number.isFinite);
    return times.length > 0 ? { at: Math.min(...times), lastError: "request_expired", audit: { type: "booking.move.fallback_call.expired", reason: "request_expired" } } : null;
  }
  return null;
}

/**
 * Chiamata di spostamento AL GIOCATORE (richiesta del gestore): riga con solo `userId`, nessun `structureId`. Si compone il suo telefono e
 * mai quello della struttura; le finestre sono quelle predefinite (09-21).
 */
function isPlayerMoveCall(row: OutboxRow): boolean {
  return row.kind === "move.fallback_call" && ((row.payload ?? {}) as Record<string, unknown>).recipientRole === "player";
}

/** Finestra di chiamata del destinatario: della struttura (gestore) o predefinita (giocatore). null = nessuna finestra abilitata. */
async function callWindowAt(row: OutboxRow, at: Date): Promise<Date | null> {
  if (isPlayerMoveCall(row)) return nextDefaultCallTime(at);
  return row.structureId ? nextCallTime(row.structureId, at) : at;
}

/** Payload per il rendering: `bookingId` è anche una colonna dell'outbox, e i bottoni dei template lo usano. */
function renderPayload(row: OutboxRow): Record<string, unknown> {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  return !payload.bookingId && row.bookingId ? { ...payload, bookingId: row.bookingId } : payload;
}

async function sendOnChannel(row: OutboxRow, kind: NotificationKind, target: ResolvedChannel): Promise<Outcome> {
  const r = renderNotification(kind, renderPayload(row), brand);

  switch (target.channel) {
    case "whatsapp": {
      // Finestra di 24h di Meta (D36): dentro (ultimo messaggio del contatto piu' recente di 24h meno il margine) parte il messaggio
      // libero, che Meta non addebita come template e che porta i bottoni di `r.buttons`; fuori, o senza data nota, il template
      // approvato (solo i template possono aprire una conversazione). La finestra la apre solo il contatto: `channel_links.last_inbound_at`.
      const windowOpen = await waWindowOpen(db, target.address, new Date()).catch((e) => {
        console.warn(`[dispatcher] ${kind} ${row.id}: finestra WhatsApp non leggibile, uso il template: ${(e as Error).message}`);
        return false;
      });
      let tpl = r.waTemplate;
      // proposta a un altro orario (Trello #126): senza il suo template vale quello di sempre (`option`, senza l'orario chiesto nei parametri)
      if (tpl?.key === "optionAlternative" && !env.TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE) tpl = { ...tpl, key: "option", bodyParams: tpl.bodyParams.slice(1) };
      // offerta di nuova ricerca dopo l'annullamento: senza il template con la domanda nel corpo vale quello a corpo fisso + messaggio di sessione
      // (il template di ripiego ha un altro corpo e nessun bottone: i payload del primo non vanno inviati)
      if (tpl?.key === "conflictCancelledRetry" && !env.TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY) tpl = { ...tpl, key: "conflictCancelled", quickReplies: [] };
      // richiesta di spostamento al giocatore: senza il suo template (env vuota) nessun template, mai quello del gestore (`moveRequest`, con
      // bottoni `gmv:` e testo per il gestore): vale il messaggio di sessione, come per ogni template non configurato
      // proposta che annulla se il giocatore rifiuta (Trello #111): senza il suo template vale quello di sempre (stessi parametri e bottoni `pmv:`)
      if (tpl?.key === "moveRequestPlayerCancel" && !env.TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER_CANCEL) tpl = { ...tpl, key: "moveRequestPlayer" };
      if (tpl?.key === "moveRequestPlayer" && !env.TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER) tpl = undefined;
      const tplName = tpl && WA_TEMPLATE_ENV[tpl.key]();
      const sendFreeform = () => (r.buttons.length ? sendWhatsAppButtons(target.address, r.text, r.buttons) : sendWhatsAppText(target.address, r.text));
      if (windowOpen) {
        try {
          const res = await sendFreeform();
          return { status: "sent", providerRef: res.providerRef };
        } catch (e) {
          // rifiuto non ritentabile (Meta ha chiuso la finestra prima di noi): una volta il template, se c'e'; altrimenti l'errore sale come sempre
          if (!tpl || !tplName || !(e instanceof ProviderError) || e.retryable) throw e;
          console.warn(`[dispatcher] ${kind} ${row.id}: messaggio libero rifiutato dentro la finestra, invio il template ${tplName}: ${e.message}`);
        }
      }
      if (tpl && tplName) {
        try {
          // i payload dei bottoni solo per i template approvati con bottoni (la verifica li ha sempre)
          const quickReplies = tpl.key === "optionAlternative" ? [] : tpl.key === "check" || buttonKeys().has(tpl.key) ? tpl.quickReplies : [];
          const sendTpl = (qr: string[]) => sendWhatsAppTemplate(target.address, { name: tplName, language: env.TELNYX_WA_TEMPLATE_LANG, bodyParams: tpl.bodyParams, quickReplies: qr });
          let res;
          try {
            res = await sendTpl(quickReplies);
          } catch (e0) {
            // proposta a un altro orario rifiutata (template non approvato): una volta quello delle opzioni, prima del messaggio di sessione
            if (tpl.key === "optionAlternative" && env.TELNYX_WA_TEMPLATE_OPTION && e0 instanceof ProviderError && !e0.retryable) {
              console.warn(`[dispatcher] ${kind} ${row.id}: template ${tplName} rifiutato, riprovo con ${env.TELNYX_WA_TEMPLATE_OPTION}: ${e0.message}`);
              res = await sendWhatsAppTemplate(target.address, {
                name: env.TELNYX_WA_TEMPLATE_OPTION,
                language: env.TELNYX_WA_TEMPLATE_LANG,
                bodyParams: tpl.bodyParams.slice(1),
                quickReplies: buttonKeys().has("option") ? tpl.quickReplies : [],
              });
            } else {
            // rifiuto non ritentabile con i payload: l'env può puntare a un template senza bottoni ma la chiave essere ancora elencata
            if (quickReplies.length === 0 || !(e0 instanceof ProviderError) || e0.retryable) throw e0;
            console.warn(`[dispatcher] ${kind} ${row.id}: template ${tplName} rifiutato con i bottoni, riprovo senza: ${e0.message}`);
            res = await sendTpl([]);
            }
          }
          // il template `prenotazione_annullata` ha il corpo fisso: l'offerta «Vuoi che cerchi un altro campo…» segue come messaggio
          // di sessione, solo se la finestra di 24h è aperta (fuori WhatsApp lo rifiuterebbe: l'offerta resta in chat e in pagina)
          const offer = renderPayload(row);
          // senza finestra aperta l'offerta non parte: niente cronologia e niente «sì» armato. Se il follow-up parte e fallisce resta la nota
          // «forse non recapitata», che dice al modello di riproporla
          let offerDelivered = true;
          if (kind === "player.conflict" && offer.stage === "cancelled" && offer.retryOffer === true && tpl.key !== "conflictCancelledRetry") {
            if (windowOpen) {
              await sendWhatsAppText(target.address, RETRY_OFFER_TEXT).catch((e2) => console.warn(`[dispatcher] ${kind} ${row.id}: offerta di ricerca non inviata: ${(e2 as Error).message}`));
            } else offerDelivered = false;
          }
          return { status: "sent", providerRef: res.providerRef, ...(offerDelivered ? {} : { offerDelivered }) };
        } catch (e) {
          // Template rifiutato (non approvato, parametri…): al giocatore non c'è altro canale di ripiego, quindi una volta
          // il messaggio di sessione. Se anche questo fallisce l'errore sale come sempre.
          // (dentro la finestra il messaggio libero e' gia' stato tentato e rifiutato: non si ripete)
          if (windowOpen || !FREEFORM_FALLBACK_KINDS.has(kind) || !(e instanceof ProviderError) || e.retryable) throw e;
          console.warn(`[dispatcher] ${kind} ${row.id}: template ${tplName} rifiutato, invio il messaggio di sessione: ${e.message}`);
        }
      }
      const res = await sendFreeform();
      return { status: "sent", providerRef: res.providerRef };
    }
    case "telegram": {
      const res = await telegramSend(target.address, r.text, {
        keyboard: r.buttons.length ? [r.buttons.map((b) => ({ text: b.title, callback_data: b.id }))] : undefined,
      });
      return { status: "sent", providerRef: res.providerRef };
    }
    case "email": {
      const res = await sendEmail({
        to: target.address,
        subject: `${brand.serviceName} - ${r.title}`,
        html: `<p>${escapeHtml(emailTextOf(r.text)).replace(/\n/g, "<br>")}</p>`,
      });
      return { status: "sent", providerRef: res.providerRef };
    }
    case "phone": {
      // Il telefono parte solo per le chiamate di PHONE_CALL_KINDS (fallback, avviso di prenotazione D2, annullamento, spostamento).
      if (!PHONE_CALL_KINDS.has(kind)) {
        // `gestore.move_request` a un gestore con il telefono come canale principale resta PWA: l'avviso e' push (`move.requested`), pagina e
        // chat; la chiamata e' la riga `move.fallback_call` (`fallbackAt` = subito), accodata da `runChangeRequestFallback`.
        return { status: "sent", note: "phone_primary_pwa_only" };
      }
      // variabili dell'assistente calcolate PRIMA di comporre il numero (Trello #68): alla risposta parte subito, coi dati giusti
      const prepared = await buildAssistantVariables(r.voiceVariables, { outboxId: row.id });
      const res = await dialCall(target.address, { outboxId: row.id, kind });
      // sessione vocale della chiamata che facciamo noi (pertinente per definizione); lega anche il `call_attempt` appena registrato
      await openOutboundSession(res.callControlId, row.id).catch((e) => console.error("[dispatcher] voice session failed:", (e as Error).message));
      await setVoiceContext(res.callControlId, { outboxId: row.id, kind, variables: r.voiceVariables, peerPhone: target.address });
      // dopo la composizione resta solo da legarle alla chiamata (token + contesto)
      await bindAssistantVariables(res.callControlId, row.id, prepared).catch((e) => console.error("[dispatcher] bindAssistantVariables failed:", (e as Error).message));
      await markActiveCall(target.address, res.callControlId).catch((e) => console.error("[dispatcher] markActiveCall failed:", (e as Error).message));
      return { status: "sent", providerRef: res.callControlId };
    }
    case "pwa":
      return { status: "sent", note: "pwa_only" };
  }
}

/** Una verifica cambia avanzamento (richiesta inviata, chiamata rinviata o composta): le card in attesa si aggiornano. */
async function notifyCheckProgress(row: OutboxRow): Promise<void> {
  if (row.kind !== "check.request" && row.kind !== "check.fallback_call") return;
  const checkId = (row.payload as { checkId?: unknown } | null)?.checkId;
  if (typeof checkId === "string") await publishCheckProgress(checkId);
}

async function auditPushWait(row: OutboxRow, kind: NotificationKind, outcome: "acked" | "fallback", run: <T>(fn: () => Promise<T>) => Promise<T>): Promise<void> {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  try {
    await run(() =>
      audit(db, {
        type: "notification.push_wait",
        entityType: "outbox",
        entityId: row.id,
        structureId: row.structureId ?? undefined,
        payload: { kind, outcome, ...(outcome === "acked" && payload.pushAckVia ? { via: payload.pushAckVia } : {}) },
      }),
    );
  } catch (e) {
    console.error("[dispatcher] push_wait audit failed:", (e as Error).message);
  }
}

/** La riga e' confermata: niente WhatsApp/Telegram, si chiude `sent`/`push_acked` (la notizia in chat PWA solo se non e' ancora entrata). */
async function closeAcked(row: OutboxRow, kind: NotificationKind, held: boolean, userId: string | null, ctx: OperationContext | undefined, run: <T>(fn: () => Promise<T>) => Promise<T>): Promise<"stop"> {
  const closed = await db
    .update(outbox)
    .set({ status: "sent", sentAt: new Date(), lastError: "push_acked" })
    .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")))
    .returning({ id: outbox.id });
  if (closed.length === 0) return "stop";
  if (!held && userId && row.attempts <= 1) recordInChat(row, kind, userId, { channel: "pwa" }, ctx);
  await auditPushWait(row, kind, "acked", run);
  await notifyCheckProgress(row);
  return "stop";
}

/**
 * Attesa della conferma della push (Trello #113), prima dell'invio WhatsApp/Telegram di verifiche e spostamenti.
 * "stop": la riga e' stata chiusa o rinviata, niente da inviare ora. "send": si invia (trattenuta e scaduta, o push non raggiungibile).
 * Vale anche con l'impostazione portata a 0 mentre la riga e' trattenuta (`pushHold`) o gia' confermata.
 */
async function pushAckGate(
  row: OutboxRow,
  kind: NotificationKind,
  payload: Record<string, unknown>,
  userId: string | null,
  ctx: OperationContext | undefined,
  run: <T>(fn: () => Promise<T>) => Promise<T>,
): Promise<"send" | "stop"> {
  const held = payload.pushHold === true;
  const seconds = domainConfig.gestorePushAckSeconds;
  /** Ultimo controllo prima dell'invio: una conferma arrivata dopo `claimDue` conta; una riga ritirata nel frattempo non parte. */
  const release = async (): Promise<"send" | "stop"> => {
    const [fresh] = await db.select({ status: outbox.status, payload: outbox.payload }).from(outbox).where(eq(outbox.id, row.id));
    if (!fresh || fresh.status !== "pending") return "stop";
    const p = (fresh.payload ?? {}) as Record<string, unknown>;
    if (str(p.pushAckAt)) return closeAcked({ ...row, payload: fresh.payload }, kind, held, userId, ctx, run);
    if (held && p.pushReleased !== true) {
      // la decisione di ripiego si registra una volta sola, anche se l'invio fallisce e la riga rientra
      await db.update(outbox).set({ payload: sql`${outbox.payload} || ${JSON.stringify({ pushReleased: true })}::jsonb` }).where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
      await auditPushWait(row, kind, "fallback", run);
    }
    return "send";
  };
  if (str(payload.pushAckAt)) return closeAcked(row, kind, held, userId, ctx, run);
  if (!held) {
    if (seconds <= 0) return "send";
    const dueAt = row.createdAt.getTime() + seconds * 1000;
    if (Date.now() >= dueAt || !row.structureId || !(await pushReachable(row.structureId))) return release();
    if (userId && row.attempts <= 1) recordInChat(row, kind, userId, { channel: "pwa" }, ctx);
    // claimDue ha gia' contato il tentativo: non si consuma per un'attesa
    await db
      .update(outbox)
      .set({ attempts: row.attempts - 1, nextAttemptAt: new Date(dueAt), payload: sql`${outbox.payload} || ${JSON.stringify({ pushHold: true })}::jsonb` })
      .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
    await notifyCheckProgress(row);
    return "stop";
  }
  const dueAt = row.createdAt.getTime() + Math.max(seconds, 0) * 1000;
  if (payload.pushReleased !== true && Date.now() < dueAt - 1000) {
    // ripresa in anticipo (riavvio, impostazione allungata): si riaspetta senza consumare il tentativo
    await db
      .update(outbox)
      .set({ attempts: row.attempts - 1, nextAttemptAt: new Date(dueAt) })
      .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
    return "stop";
  }
  // attesa scaduta senza conferma: la verifica deve essere ancora aperta e senza «sì», la richiesta ancora in attesa
  if (!(await stillOpenAfterHold(kind, payload))) {
    await db.update(outbox).set({ status: "failed", lastError: "cancelled:not_pending" }).where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
    await notifyCheckProgress(row);
    return "stop";
  }
  return release();
}

async function stillOpenAfterHold(kind: NotificationKind, payload: Record<string, unknown>): Promise<boolean> {
  if (kind === "check.request") {
    const checkId = str(payload.checkId);
    const [c] = checkId ? await db.select({ status: schema.availabilityChecks.status, yesAt: schema.availabilityChecks.yesAt }).from(schema.availabilityChecks).where(eq(schema.availabilityChecks.id, checkId)) : [];
    return c?.status === "CHECKING" && !c.yesAt;
  }
  const requestId = str(payload.requestId);
  const [rq] = requestId ? await db.select({ status: schema.changeRequests.status }).from(schema.changeRequests).where(eq(schema.changeRequests.id, requestId)) : [];
  return rq?.status === "pending";
}

export async function processRow(row: OutboxRow): Promise<void> {
  const kind = row.kind as NotificationKind;
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const ctx = await operationContextOf(payload, row);
  const run = <T>(fn: () => Promise<T>) => (ctx ? runInOperation(ctx, fn) : fn());

  let userId = row.userId;
  let target: ResolvedChannel | undefined;
  try {
    if (row.channel && row.channel !== "pwa") {
      // Canale forzato: indirizzo dal link / telefono del destinatario.
      const resolved = await resolvePreferredChannel({ userId: row.userId, structureId: row.structureId });
      userId ??= resolved.userId;
      target = await forcedTarget(row.channel, resolved, row);
    } else {
      const resolved = await resolvePreferredChannel({ userId: row.userId, structureId: row.structureId });
      userId ??= resolved.userId;
      target = (await originTarget(row, kind, payload, resolved)) ?? resolved;
    }

    if (target.channel === "phone" && PHONE_CALL_KINDS.has(kind)) {
      // dopo l'inizio della partita (annullamento) o la scadenza della richiesta (spostamento) la chiamata non ha più senso
      const cutoff = callCutoff(kind, payload);
      if (cutoff && Date.now() >= cutoff.at) {
        await db.update(outbox).set({ status: "failed", lastError: cutoff.lastError }).where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
        await db.insert(schema.eventsAudit).values({
          type: cutoff.audit.type,
          entityType: "booking",
          entityId: row.bookingId ?? undefined,
          actorRole: "system",
          payload: { reason: cutoff.audit.reason, ...(str(payload.requestId) ? { requestId: str(payload.requestId) } : {}) },
          operationId: str(payload.operationId) ?? null,
        });
        return;
      }
      if (WINDOWED_CALL_KINDS.has(kind) && (row.structureId || isPlayerMoveCall(row))) {
        // La finestra si controlla al momento della chiamata: copre backoff e righe dovute in ritardo.
        const open = await callWindowAt(row, new Date());
        if (!open) return retireNoWindow(row);
        if (open.getTime() > Date.now() + 1000) {
          await db
            .update(outbox)
            .set({ attempts: row.attempts - 1, nextAttemptAt: open })
            .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
          await notifyCheckProgress(row);
          return;
        }
      }
      let until: number | null = null;
      if (INFO_CALL_KINDS.has(kind) && Date.now() < row.createdAt.getTime() + PHONE_NOTICE_MIN_DELAY_MS) {
        until = row.createdAt.getTime() + PHONE_NOTICE_MIN_DELAY_MS;
      } else if (await isOnActiveCall(target.address)) {
        until = Date.now() + ACTIVE_CALL_DEFER_MS;
      }
      if (until !== null) {
        // claimDue ha gia' contato il tentativo: non si consuma per un rinvio.
        const at = await withinCallWindow(row, kind, new Date(until));
        if (!at) return retireNoWindow(row);
        await db
          .update(outbox)
          .set({ attempts: row.attempts - 1, nextAttemptAt: at })
          .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
        await notifyCheckProgress(row);
        return;
      }
    }

    // a move call is only worth dialing while its request is still pending (an answer may have come while the row was leased)
    if (kind === "move.fallback_call" && target.channel === "phone") {
      const requestId = str(payload.requestId);
      const [rq] = requestId ? await db.select({ status: schema.changeRequests.status }).from(schema.changeRequests).where(eq(schema.changeRequests.id, requestId)) : [];
      if (rq?.status !== "pending") {
        await db.update(outbox).set({ status: "failed", lastError: "cancelled:move_request_not_pending" }).where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
        await db.insert(schema.eventsAudit).values({
          type: "booking.move.fallback_call.cancelled",
          entityType: "booking",
          entityId: row.bookingId ?? undefined,
          actorRole: "system",
          payload: { requestId: requestId ?? null, reason: "request_not_pending" },
          operationId: str(payload.operationId) ?? null,
        });
        return;
      }
    }

    const chosen: ResolvedChannel = target;
    // Push prima (Trello #113): WhatsApp/Telegram e' il ripiego di una push non confermata
    // (anche con l'impostazione a 0, se la riga e' gia' trattenuta o confermata: va chiusa o rilasciata come si deve)
    if (PUSH_FIRST_KINDS.has(kind) && row.channel == null && (target.channel === "whatsapp" || target.channel === "telegram") && (domainConfig.gestorePushAckSeconds > 0 || payload.pushHold === true || str(payload.pushAckAt))) {
      if ((await pushAckGate(row, kind, payload, userId, ctx, run)) === "stop") return;
    }
    const outcome = await run(async () => {
      // Il push al giocatore non dipende dal canale: parte anche se l'invio fallisce, ma una volta sola per riga
      // (solo al primo tentativo; i ritentativi dello stesso invio non lo ripetono).
      try {
        return await sendOnChannel(row, kind, chosen);
      } finally {
        if (userId && row.attempts <= 1) {
          if (PLAYER_KINDS.has(kind)) {
            const r = renderNotification(kind, renderPayload(row), brand);
            const push = sendPush(userId, { title: r.title, body: pushBodyOf(kind, r, renderPayload(row)), url: playerPushUrl(kind as PlayerKind, row, renderPayload(row)), tag: kind });
            await waitAtMost(push, dispatchWaits.pushMs, "push");
          }
          // lo stesso avviso entra nella cronologia della PWA (Trello #60; S4: anche del gestore): senza attendere, e senza inviare nulla
          // (una riga trattenuta per la push l'ha gia' registrata quando e' stata trattenuta: non si ripete al rilascio)
          if (payload.pushHold !== true) recordInChat(row, kind, userId, { channel: "pwa" }, ctx);
        }
      }
    });
    // lo stato si scrive subito dopo l'invio: un riavvio durante le attese qui sotto non deve far ripartire il messaggio
    await db
      .update(outbox)
      .set({ status: outcome.status, providerRef: outcome.providerRef ?? null, sentAt: new Date(), lastError: outcome.note ?? null })
      .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending"))); // a row retired meanwhile stays retired
    // e in quella del canale testuale su cui è stato davvero consegnato (la chat si crea se manca)
    // per il gestore si attende: la registrazione vede la conferma armata prima che il disarmo qui sotto la tolga
    await notifyCheckProgress(row);
    const delivered = outcome.status === "sent" ? recordDelivered(row, kind, userId, chosen, ctx, outcome.offerDelivered) : undefined;
    // un avviso al gestore su WhatsApp/Telegram: una conferma di annullamento armata prima non vale più
    const { channel, address } = chosen;
    if (!PLAYER_KINDS.has(kind) && (channel === "whatsapp" || channel === "telegram")) {
      await waitAtMost(Promise.resolve(delivered).then(() => disarmGestoreConfirmation(channel, address)), dispatchWaits.chatMs, "disarm");
    }
  } catch (e) {
    const err = e as Error;
    if (isPhoneBusy(e, row, kind)) {
      const deferrals = (Number(payload.deferrals) || 0) + 1;
      if (deferrals <= MAX_BUSY_DEFERRALS) {
        console.warn(`[dispatcher] ${row.kind} ${row.id}: phone busy, deferral ${deferrals}/${MAX_BUSY_DEFERRALS}`);
        const at = await withinCallWindow(row, kind, new Date(Date.now() + domainConfig.phoneBusyDeferSec * 1000));
        if (!at) return retireNoWindow(row); // niente recordCallOutcome: nessuna richiamata fuori finestra
        await db
          .update(outbox)
          .set({
            attempts: row.attempts - 1,
            nextAttemptAt: at,
            lastError: err.message.slice(0, 500),
            // merge in SQL: una modifica del payload arrivata durante il lease (nuovo orario, scelta del campo) non si perde
            payload: sql`${outbox.payload} || ${JSON.stringify({ deferrals })}::jsonb`,
          })
          .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
        await notifyCheckProgress(row);
        return;
      }
      // Troppi rinvii: la normale policy di richiamata (PHONE_RETRY_INTERVAL_MIN) prende il posto.
      console.error(`[dispatcher] ${row.kind} ${row.id}: phone busy beyond ${MAX_BUSY_DEFERRALS} deferrals -> no_answer`);
      // una riga ritirata durante il lease resta ritirata e non genera richiamate
      const busyRetired = await db
        .update(outbox)
        .set({ status: "failed", lastError: err.message.slice(0, 500) })
        .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")))
        .returning({ id: outbox.id });
      if (busyRetired.length === 0) return;
      try {
        await domainCommands.recordCallOutcome({ outboxId: row.id, outcome: "no_answer" });
      } catch (e2) {
        console.error("[dispatcher] recordCallOutcome failed:", (e2 as Error).message);
      }
      return;
    }
    const retryable = e instanceof ProviderError ? e.retryable : false;
    const giveUp = !retryable || row.attempts >= OUTBOX_MAX_ATTEMPTS;
    console.error(`[dispatcher] ${row.kind} ${row.id} attempt ${row.attempts}: ${err.message}`);
    let lastError = err.message.slice(0, 500);
    // Solo un rifiuto definitivo dell'invio (ProviderError non riprovabile): un errore dopo l'invio, o un timeout
    // ripetuto, potrebbe essere un messaggio gia' consegnato e il ripiego lo duplicherebbe.
    const rejected = e instanceof ProviderError && !e.retryable;
    if (rejected && target && userId && isFallbackEligible(kind, row, target)) {
      const fb = await tryFallback(row, kind, target.channel, userId, err.message, run, ctx);
      if (fb.sent) {
        await notifyCheckProgress(row); // consegnata sul canale di ripiego: la card passa a «messaggio inviato»
        return;
      }
      lastError = fb.note ? `${err.message.slice(0, 500 - fb.note.length - 1)} ${fb.note}` : lastError;
    }
    // solo se la riga è ancora in coda: una riga ritirata durante il lease (verifica chiusa, prenotazione annullata) non torna pending
    const stillQueued = await db
      .update(outbox)
      .set({
        status: giveUp ? "failed" : "pending",
        lastError,
        nextAttemptAt: new Date(Date.now() + backoffMs(row.attempts)),
      })
      .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")))
      .returning({ id: outbox.id });
    if (stillQueued.length > 0 && giveUp && PHONE_CALL_KINDS.has(kind) && row.channel !== "pwa") {
      try {
        await domainCommands.recordCallOutcome({ outboxId: row.id, outcome: "failed", reason: lastError, channel: target?.channel });
      } catch (e2) {
        console.error("[dispatcher] recordCallOutcome failed:", (e2 as Error).message);
      }
    }
  }
}

/** Il ripiego vale per i soli avvisi al gestore, su un canale messaggio e mai se il canale era forzato al telefono. */
function isFallbackEligible(kind: NotificationKind, row: OutboxRow, target: ResolvedChannel): boolean {
  if (kind !== "check.request" && kind !== "gestore.move_request" && !INFO_CALL_KINDS.has(kind)) return false;
  if (row.channel === "phone") return false;
  return target.channel === "whatsapp" || target.channel === "telegram" || target.channel === "email";
}

/**
 * Rifiuto definitivo del provider: ogni canale alternativo e' tentato UNA volta, in ordine. Il primo che riesce chiude
 * la riga come `sent` (lastError conserva il motivo originale). La riga non resta mai `pending`: si rischierebbe un
 * doppio invio. Ritorna `sent: false` (con una nota sugli alternativi falliti) se nessuno ha funzionato.
 */
async function tryFallback(
  row: OutboxRow,
  kind: NotificationKind,
  from: ResolvedChannel["channel"],
  userId: string,
  reason: string,
  run: <T>(fn: () => Promise<T>) => Promise<T>,
  ctx: OperationContext | undefined,
): Promise<{ sent: boolean; note?: string }> {
  let alternates: ResolvedChannel[] = [];
  try {
    alternates = await fallbackChannelsFor({ userId, structureId: row.structureId }, [from]);
  } catch (e) {
    console.error("[dispatcher] fallback lookup failed:", (e as Error).message);
  }
  const failed: string[] = [];
  for (const alt of alternates) {
    let outcome: Outcome | null = null;
    let altReason = "";
    try {
      outcome = await run(() => sendOnChannel(row, kind, alt));
    } catch (e) {
      altReason = (e as Error).message;
      failed.push(alt.channel);
    }
    try {
      await run(() =>
        audit(db, {
          type: "notification.channel_fallback",
          entityType: "outbox",
          entityId: row.id,
          payload: { kind, from, to: alt.channel, reason: outcome ? reason : altReason, ok: Boolean(outcome) },
        }),
      );
    } catch (e) {
      console.error("[dispatcher] fallback audit failed:", (e as Error).message);
    }
    if (outcome) {
      console.warn(`[dispatcher] ${row.kind} ${row.id}: ${from} rejected, sent on ${alt.channel}`);
      // l'avviso è nella chat del canale su cui è arrivato davvero
      recordDelivered(row, kind, userId, alt, ctx);
      try {
        await db
          .update(outbox)
          .set({
            status: "sent",
            providerRef: outcome.providerRef ?? null,
            sentAt: new Date(),
            lastError: `fallback ${from}->${alt.channel}: ${reason}`.slice(0, 500),
          })
          .where(eq(outbox.id, row.id));
      } catch (e) {
        // Il messaggio e' partito: non si interrompe il lotto. La riga resta affittata e verra' ripresa.
        console.error(`[dispatcher] ${row.kind} ${row.id}: fallback sent but row update failed:`, (e as Error).message);
      }
      return { sent: true };
    }
  }
  return { sent: false, note: failed.length ? `(fallback failed: ${failed.join(", ")})` : undefined };
}

/** Le domande di verifica non squillano fuori dalle finestre di chiamata della struttura. */
async function withinCallWindow(row: OutboxRow, kind: NotificationKind, at: Date): Promise<Date | null> {
  if (!WINDOWED_CALL_KINDS.has(kind) || (!row.structureId && !isPlayerMoveCall(row))) return at;
  return callWindowAt(row, at); // null: nessuna finestra abilitata
}

/** Nessuna finestra abilitata: la chiamata non parte, la riga si ritira e la verifica scade (come a richiamate esaurite). */
async function retireNoWindow(row: OutboxRow): Promise<void> {
  console.warn(`[dispatcher] ${row.kind} ${row.id}: no enabled call window, row retired`);
  await db
    .update(outbox)
    .set({ status: "failed", lastError: "no_window" })
    .where(and(eq(outbox.id, row.id), eq(outbox.status, "pending")));
  try {
    await domainCommands.expireFallbackNoWindow({ outboxId: row.id });
  } catch (e) {
    console.error("[dispatcher] expireFallbackNoWindow failed:", (e as Error).message);
  }
}

/** Errore Telnyx di limite chiamate simultanee su un invio telefonico. */
function isPhoneBusy(e: unknown, row: OutboxRow, kind: NotificationKind): boolean {
  if (!(e instanceof ProviderError) || e.provider !== "telnyx") return false;
  if (!PHONE_CALL_KINDS.has(kind)) return false;
  return row.channel !== "pwa" && TELNYX_BUSY_CODES.has(String(e.code));
}

async function linkedAddress(userId: string, provider: "whatsapp" | "telegram"): Promise<string | undefined> {
  const [l] = await db
    .select({ chatId: schema.channelLinks.chatId, externalUserId: schema.channelLinks.externalUserId })
    .from(schema.channelLinks)
    .where(and(eq(schema.channelLinks.userId, userId), eq(schema.channelLinks.provider, provider), eq(schema.channelLinks.status, "active")))
    .limit(1);
  return l?.chatId ?? l?.externalUserId ?? undefined;
}

/** D66: canale da cui e' partita la ricerca, per gli avvisi del giocatore su ricerca/prenotazione (undefined = il principale). */
async function originTarget(row: OutboxRow, kind: NotificationKind, payload: Record<string, unknown>, resolved: ResolvedChannel): Promise<ResolvedChannel | undefined> {
  if (!row.userId || !PLAYER_KINDS.has(kind)) return undefined;
  const scope = PLAYER_PUSH_TARGET[kind as PlayerKind];
  if (scope !== "search" && scope !== "booking") return undefined;
  const bookingId = row.bookingId ?? str(payload.bookingId);
  const searchId = str(payload.searchId) ?? (bookingId ? await searchIdOfBooking(bookingId) : null);
  const origin = searchId ? await searchOriginChannel(row.userId, searchId) : null;
  return origin && origin.channel !== resolved.channel ? origin : undefined;
}

async function forcedTarget(channel: string, resolved: ResolvedChannel, row: OutboxRow): Promise<ResolvedChannel> {
  if (channel === "phone") {
    // the player of a move call is dialed on their own number, whatever else resolves (never the structure's phone)
    if (isPlayerMoveCall(row)) {
      const [u] = row.userId ? await db.select({ p: schema.users.phoneE164, v: schema.users.phoneVerifiedAt }).from(schema.users).where(eq(schema.users.id, row.userId)).limit(1) : [];
      if (u?.p && u.v) return { channel: "phone", address: u.p };
      throw new ProviderError("no phone number for recipient", "phone", false, "no_phone");
    }
    if (resolved.channel === "phone") return resolved;
    const [s] = row.structureId
      ? await db.select({ p: schema.structures.contactPhoneE164 }).from(schema.structures).where(eq(schema.structures.id, row.structureId)).limit(1)
      : [];
    if (s?.p) return { channel: "phone", address: s.p };
    if (row.userId) {
      const [u] = await db.select({ p: schema.users.phoneE164 }).from(schema.users).where(eq(schema.users.id, row.userId)).limit(1);
      if (u?.p) return { channel: "phone", address: u.p };
    }
    throw new ProviderError("no phone number for recipient", "phone", false, "no_phone");
  }
  if (resolved.channel === channel) return resolved;
  // WhatsApp/Telegram non principale ma collegato (es. avviso di fine prova dopo il passaggio al piano gratuito, Trello #115)
  if ((channel === "whatsapp" || channel === "telegram") && row.userId) {
    // il piano gratuito non comprende WhatsApp: solo gli avvisi di uscita dal piano vi passano ancora
    if (channel === "whatsapp" && !PLAN_EXIT_KINDS.has(row.kind as NotificationKind) && (await whatsappExcluded(row.userId))) {
      throw new ProviderError("recipient's plan has no whatsapp", channel, false, "no_channel");
    }
    const address = await linkedAddress(row.userId, channel);
    if (address) return { channel, address };
  }
  throw new ProviderError(`recipient has no ${channel} channel`, channel, false, "no_channel");
}

export async function dispatchOnce(limit = 10): Promise<number> {
  const rows = await claimDue(limit);
  for (const r of rows) await processRow(r);
  return rows.length;
}

export function startOutboxDispatcher(intervalMs = 3000): () => void {
  if (!intervalMs) return () => undefined;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    dispatchOnce()
      .catch((e) => console.error("[dispatcher] tick failed:", (e as Error).message))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
