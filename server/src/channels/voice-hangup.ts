/**
 * Riaggancio di sicurezza delle chiamate vocali (Trello #68): l'assistente chiude da solo col tool
 * `hangup`, ma se non lo fa la chiamata resta aperta. Questi job la chiudono via Call Control.
 */
import { scheduler } from "../domain/scheduler";
import { markVoiceBlocked } from "../agent/sessions";
import { hangupCall } from "../metering/providers/telnyx";
import { getVoiceContext, isLineHeldByOtherCall, setVoiceContext } from "./voice-context";

/**
 * Dopo l'esito registrato: tempo per far finire il saluto di chiusura. Ogni tool successivo lo rinnova. Sono 90 s perché dopo l'esito
 * il gestore può fare richieste in più (D63) con più battute senza chiamare tool.
 */
export const HANGUP_GRACE_MS = 90_000;
/** Il gestore deve rispondere a una domanda di conferma (Trello #103): il riaggancio di sicurezza in attesa si porta a 90 s (mai più corto dell'attesa dopo l'esito). */
export const CONFIRM_GRACE_MS = 90_000;
/**
 * Durata massima di una chiamata in uscita, per modalità: oltre, la chiamata viene chiusa. Le chiamate al gestore durano fino a 330 s
 * (il gestore può dettare altre azioni dopo lo scopo della chiamata); il motore di ripiego di Telnyx taglia comunque a 180 s.
 * La chiamata di spostamento al giocatore resta a 150 s.
 */
export const MAX_CALL_MS: Record<string, number> = { availability_check: 330_000, booking_notice: 330_000, booking_cancelled: 330_000, move_request: 330_000, move_result: 330_000 };
const MAX_CALL_BY_KIND: Record<string, number> = { "check.fallback_call": 330_000, "booking.notice": 330_000, "gestore.booking_cancelled": 330_000, "gestore.move_result": 330_000, "move.fallback_call": 330_000 };
const DEFAULT_MAX_CALL_MS = 330_000;
const PLAYER_MOVE_MAX_CALL_MS = 150_000;
/**
 * Durata massima di una chiamata in ingresso (Trello #155): l'agente chiude da solo a 360 s (`max_duration_seconds` in docs/elevenlabs-agent.md),
 * piu' 30 s per risposta e trasferimento. Se quel valore sale, va alzato anche questo.
 */
export const INBOUND_MAX_CALL_MS = 390_000;

/** Durata massima di una chiamata in uscita: dalla modalità, poi dal tipo di notifica, altrimenti il default. Lo spostamento verso il giocatore è più breve. */
export function maxCallMs(callMode?: string, kind?: string, calleeRole?: string): number {
  if (calleeRole === "player" && (callMode === "move_request" || kind === "move.fallback_call")) return PLAYER_MOVE_MAX_CALL_MS;
  return (callMode && MAX_CALL_MS[callMode]) || (kind && MAX_CALL_BY_KIND[kind]) || DEFAULT_MAX_CALL_MS;
}

export type HangupReason = "outcome" | "max_duration";

/**
 * Pianifica il riaggancio di `callControlId` tra `delayMs`. Per `outcome` registra anche `hangupNotBefore`:
 * un job più vecchio, se nel frattempo la conversazione è andata avanti, non chiude. Non lancia mai.
 */
export async function scheduleHangup(callControlId: string, reason: HangupReason, delayMs: number, peerPhone?: string): Promise<void> {
  try {
    let at = new Date(Date.now() + delayMs);
    const ctx = await getVoiceContext(callControlId);
    const peer = peerPhone ?? ctx?.peerPhone;
    if (reason === "outcome") {
      // un rinnovo non accorcia mai un riaggancio già fissato più in là
      const later = ctx?.hangupNotBefore ? Date.parse(ctx.hangupNotBefore) : 0;
      if (later > at.getTime()) at = new Date(later);
      await setVoiceContext(callControlId, { hangupNotBefore: at.toISOString() });
    }
    await scheduler.scheduleVoiceHangup(callControlId, peer, at, reason);
  } catch (e) {
    console.error("[voice] scheduleHangup failed:", (e as Error).message);
  }
}

/** Un tool chiamato dopo l'esito (es. un'occupazione dettata a fine chiamata): sposta in avanti il riaggancio. */
export async function extendHangupGrace(callControlId: string, ms: number = HANGUP_GRACE_MS): Promise<void> {
  try {
    const ctx = await getVoiceContext(callControlId);
    if (ctx?.hangupNotBefore) await scheduleHangup(callControlId, "outcome", ms, ctx.peerPhone);
  } catch (e) {
    console.error("[voice] extendHangupGrace failed:", (e as Error).message);
  }
}

/**
 * Worker: chiude la chiamata se non è già finita (`endedAt`), se per `outcome` non è stata rinnovata una scadenza
 * più tarda, e se la linea non è passata a un'altra chiamata (la durata massima di una chiamata in ingresso vale comunque:
 * chi chiama due volte dallo stesso numero non tiene aperta la prima). La POST è per `call_control_id`: su una chiamata
 * già chiusa è un no-op.
 */
export async function runVoiceHangup(callControlId: string, peerPhone?: string, reason?: string, now: Date = new Date()): Promise<boolean> {
  const ctx = await getVoiceContext(callControlId);
  if (ctx?.endedAt) return false;
  if (reason === "outcome" && ctx?.hangupNotBefore && Date.parse(ctx.hangupNotBefore) > now.getTime() + 1000) return false;
  const peer = peerPhone ?? ctx?.peerPhone;
  const inboundMax = reason === "max_duration" && ctx?.direction === "incoming";
  if (!inboundMax && peer && (await isLineHeldByOtherCall(peer, callControlId))) return false;
  await hangupCall(callControlId);
  console.log("[voice] backup hangup", { callControlId, reason });
  // chiusa da noi alla durata massima: per la sessione l'agente ha smesso di rispondere (docs/07, #72)
  if (reason === "max_duration") await markVoiceBlocked(callControlId, "voice_max_duration").catch((e) => console.error("[voice] markVoiceBlocked failed:", (e as Error).message));
  return true;
}
