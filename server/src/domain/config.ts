/**
 * Runtime knobs of the domain. Initialised from `env`, mutable so tests can flip them
 * without reloading modules (env is frozen at import).
 */
import { env } from "../config/env";

export const SLOT_MINUTES = 90;
export const SLOT_MS = SLOT_MINUTES * 60_000;

export interface DomainConfig {
  gestoreCheckFallbackMinutes: number;
  /** After a «sì» without a field, minutes before the fallback call asks which field. */
  gestoreFieldChoiceMinutes: number;
  phoneRetryIntervalMin: number;
  phoneRetryMax: number;
  /** Giorni di grazia tra la richiesta di eliminazione account e la cancellazione (0 = subito). */
  accountDeletionGraceDays: number;
  /** Alla creazione di un avviso di struttura/campo: giorni entro cui le prenotazioni dei giocatori vengono avvisate (0 = nessuno). */
  noticeAlertDays: number;
  /** Tetto di turni col modello per account: ultima ora e ultime 24 ore. */
  agentTurnsPerHour: number;
  agentTurnsPerDay: number;
  /** Tetto di sicurezza di token OpenAI per account nelle ultime 24 ore, per ogni piano e ruolo (0 = nessuna spesa). */
  agentTokensPerDay: number;
  /** Trascrizioni (dettatura) per account: ultima ora e ultime 24 ore. */
  transcriptionsPerHour: number;
  transcriptionsPerDay: number;
  /** Chiamate in uscita in corso contemporaneamente (concurrent_call_limit del profilo Telnyx); applicato a Telnyx al salvataggio. */
  phoneConcurrentCalls: number;
  /** Secondi di rinvio di una chiamata rifiutata da Telnyx per limite di chiamate simultanee (90042). */
  phoneBusyDeferSec: number;
  /** Secondi di attesa della conferma della push al gestore prima del ripiego WhatsApp/Telegram per verifiche e spostamenti (0 = subito, in parallelo; Trello #113). */
  gestorePushAckSeconds: number;
  /** Euro per un dollaro: conversione dei prezzi e dei costi reali in USD dei fornitori (docs/07 §3). */
  usdEurRate: number;
  /** Piani (Trello #115): prezzi mensili in euro, giorni di prova e tetto giornaliero di token del piano gratuito. */
  playerPlanPriceEur: number;
  gestorePlanPriceEur: number;
  playerTrialDays: number;
  gestoreTrialDays: number;
  playerFreeDailyTokens: number;
  /** Richieste di spostamento (Trello #79/#80): off = endpoint «disabled», strumenti dell'agente e azioni web nascosti. */
  moveRequests: boolean;
  /** Fallback timezone when a structure does not define one. */
  timezone: string;
}

export const domainConfig: DomainConfig = {
  gestoreCheckFallbackMinutes: env.GESTORE_CHECK_FALLBACK_MINUTES,
  gestoreFieldChoiceMinutes: env.GESTORE_FIELD_CHOICE_MINUTES,
  phoneRetryIntervalMin: env.PHONE_RETRY_INTERVAL_MIN,
  phoneRetryMax: env.PHONE_RETRY_MAX,
  accountDeletionGraceDays: env.ACCOUNT_DELETION_GRACE_DAYS,
  noticeAlertDays: env.NOTICE_ALERT_DAYS,
  agentTurnsPerHour: env.AGENT_TURNS_PER_HOUR,
  agentTurnsPerDay: env.AGENT_TURNS_PER_DAY,
  // un turno ne usa circa 20.000 (giocatore) o 35.000 (gestore), quasi tutti istruzioni e cronologia rimandate a ogni giro
  agentTokensPerDay: 3_000_000,
  transcriptionsPerHour: 20,
  transcriptionsPerDay: 60,
  phoneConcurrentCalls: env.PHONE_CONCURRENT_CALLS,
  phoneBusyDeferSec: env.PHONE_BUSY_DEFER_SEC,
  gestorePushAckSeconds: env.GESTORE_PUSH_ACK_SECONDS,
  usdEurRate: env.REPORT_USD_EUR_RATE,
  playerPlanPriceEur: env.PLAYER_PLAN_PRICE_EUR,
  gestorePlanPriceEur: env.GESTORE_PLAN_PRICE_EUR,
  playerTrialDays: env.PLAYER_TRIAL_DAYS,
  gestoreTrialDays: env.GESTORE_TRIAL_DAYS,
  playerFreeDailyTokens: env.PLAYER_FREE_DAILY_TOKENS,
  moveRequests: env.MOVE_REQUESTS,
  timezone: "Europe/Rome",
};

export function setDomainConfig(patch: Partial<DomainConfig>): void {
  Object.assign(domainConfig, patch);
}
