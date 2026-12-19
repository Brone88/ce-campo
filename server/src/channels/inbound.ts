/**
 * Punto di ingresso del testo libero ricevuto da Telegram/WhatsApp. Il task agente (4) installa il
 * suo handler con setInboundTextHandler; fino ad allora risponde l'adattatore legacy (legacy-agent.ts).
 */
import type { TapInput } from "../agent/orchestrator";
import { maintenanceCopy } from "../agent/copy";
import { isMaintenance } from "../domain/maintenance";
import { legacyAgentReply } from "./legacy-agent";

export interface InboundText {
  channel: "telegram" | "whatsapp";
  user: { id: string; role: "player" | "gestore" };
  /** Chiave esterna della conversazione (chat id Telegram, numero WhatsApp). */
  externalKey: string;
  /** Testo del messaggio; per un tocco su un bottone di template è l'etichetta del bottone. */
  text: string;
  /** Tocco su un bottone di template, già risolto dal canale: l'agente lo esegue/legge come un turno proprio. */
  tap?: TapInput;
}
export type InboundTextResult = { text: string | null; links?: Array<{ label: string; url: string }>; searchStarted?: string } | void;
export type InboundTextHandler = (m: InboundText) => Promise<InboundTextResult>;

let handler: InboundTextHandler = legacyAgentReply;

export function setInboundTextHandler(h: InboundTextHandler | null) {
  handler = h ?? legacyAgentReply;
}

/** Il canale invia al mittente il testo restituito (se presente). */
export function onInboundText(m: InboundText): Promise<InboundTextResult> {
  // rete di sicurezza della manutenzione (Trello #130): i canali la controllano gia' prima, qui nessun altro percorso arriva all'agente
  if (isMaintenance(m.user.role)) return Promise.resolve({ text: maintenanceCopy().chat[m.user.role] });
  return handler(m);
}
