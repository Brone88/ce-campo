import type { ChatResultState, ChatWidget } from "@cecampo/shared";

export type ResultCardWidget = Extract<ChatWidget, { type: "result_card" }>;

/** Lo stato vivo di ciò che la scheda mostra: la ricerca (opzione) o la prenotazione. */
export interface LiveCardState {
  state: ChatResultState;
  /** Solo per le ricerche: l'opzione che la ricerca offre adesso (null = nessuna). */
  optionId?: string | null | undefined;
}

/**
 * I pulsanti salvati in una scheda sono ancora usabili: ci sono, e lo stato vivo è quello in cui sono stati offerti
 * (e, se la scheda è legata a un'opzione, è ancora la stessa). Senza stato vivo restano quelli salvati.
 */
export function buttonsUsable(widget: ResultCardWidget, live: LiveCardState | undefined): boolean {
  if (!widget.actions || widget.actions.length === 0) return false;
  if (!live) return true;
  return live.state === widget.state && (!widget.refs?.optionId || live.optionId === widget.refs.optionId);
}
