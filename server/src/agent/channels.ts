/**
 * Canali testuali (Telegram / WhatsApp): il testo libero arriva qui con utente e ruolo gia risolti dal canale.
 * I widget si degradano a testo senza numeri: si risponde a parole (sì / no, il nome della scheda, «la prima»), risolte
 * in modo deterministico dall'orchestratore (`option-reply.ts`, D37). Bottoni nativi: vedi docs del report (il webhook accetta solo `{text}`).
 */
import { brand } from "../config/env";
import { setInboundTextHandler, type InboundText, type InboundTextResult } from "../channels/inbound";
import { handleTurn } from "./orchestrator";

export async function agentInboundText(m: InboundText): Promise<InboundTextResult> {
  try {
    const r = await handleTurn({
      userId: m.user.id,
      role: m.user.role,
      channel: m.channel,
      externalKey: m.externalKey,
      input: m.tap ? { tap: m.tap } : { text: m.text },
    });
    return { text: r.plainText || null, ...(r.links?.length ? { links: r.links } : {}), ...(r.searchStarted ? { searchStarted: r.searchStarted } : {}) };
  } catch (e) {
    console.error("[agent] inbound text failed:", (e as Error).message);
    return { text: `${brand.agentName} non è al momento disponibile. Riprova tra poco.` };
  }
}

let registered = false;
/** Sostituisce l'adattatore legacy. Idempotente. */
export function registerAgentChannels(): void {
  if (registered) return;
  registered = true;
  setInboundTextHandler(agentInboundText);
}
