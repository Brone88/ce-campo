/**
 * Punto di ingresso del testo libero ricevuto da Telegram/WhatsApp. Il task agente (4) installa il
 * suo handler con setInboundTextHandler; fino ad allora risponde l'adattatore legacy (legacy-agent.ts).
 */
import { legacyAgentReply } from "./legacy-agent";

export interface InboundText {
  channel: "telegram" | "whatsapp";
  user: { id: string; role: "player" | "gestore" };
  /** Chiave esterna della conversazione (chat id Telegram, numero WhatsApp). */
  externalKey: string;
  text: string;
}
export type InboundTextResult = { text: string | null } | void;
export type InboundTextHandler = (m: InboundText) => Promise<InboundTextResult>;

let handler: InboundTextHandler = legacyAgentReply;

export function setInboundTextHandler(h: InboundTextHandler | null) {
  handler = h ?? legacyAgentReply;
}

/** Il canale invia al mittente il testo restituito (se presente). */
export function onInboundText(m: InboundText): Promise<InboundTextResult> {
  return handler(m);
}
