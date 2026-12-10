/**
 * Lo stato di adesso di una scheda della chat del giocatore (Trello #125): lo usano la scheda intera e la riga di riferimento,
 * così dicono sempre la stessa cosa. Senza una sorgente viva (in caricamento, in errore, struttura assente) vale lo stato salvato.
 */
import type { Booking, ChatResultState, SearchView } from "@cecampo/shared";
import type { CopyKey, CopyVars } from "../../copy/it";
import { bookingStateOf } from "../bookingStatus";
import { chatStateOf, optionOutcomeLabel, type SearchOption } from "../searchOption";
import type { ResultCardWidget } from "./buttonsUsable";

export type LiveSource = { option: SearchOption; status: SearchView["status"] } | { booking: Booking };

export interface LiveStatus {
  state: ChatResultState;
  /** L'etichetta al posto di quella dello stato («Chiuso · Ferie»), se ce n'è una. */
  label: string | undefined;
}

export function liveStatus(widget: ResultCardWidget, source: LiveSource | undefined, t: (key: CopyKey, vars?: CopyVars) => string): LiveStatus {
  if (!source) return { state: widget.state, label: widget.statusLabel };
  if ("booking" in source) {
    const state = bookingStateOf(source.booking);
    // l'etichetta salvata («Annullata dalla struttura») resta finché lo stato è quello salvato; se cambia, vale quella della prenotazione viva
    return { state, label: state === widget.state ? widget.statusLabel : source.booking.status === "CANCELLED" ? t("history.cancelled") : undefined };
  }
  const state = chatStateOf(source.option, source.status);
  // l'etichetta viene solo dall'opzione dal vivo: quella salvata nella scheda («Chiuso») sopravvivrebbe a una riapertura
  return { state, label: state === "unavailable" || state === "external" ? optionOutcomeLabel(source.option, t) : undefined };
}
