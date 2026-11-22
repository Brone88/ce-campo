/** Come si legge un'opzione di ricerca (SearchView): condiviso dalla pagina della ricerca e dalle schede della chat. */
import type { ChatResultState, SearchView } from "@cecampo/shared";
import { euro, priceRange } from "./format";

export type SearchOption = SearchView["options"][number];

/** Prezzo del campo assegnato, altrimenti l'intervallo delle strutture ancora in gioco. */
export const optionPriceLabel = (o: SearchOption): string => (o.priceCents != null ? euro(o.priceCents) : priceRange(o.priceMinCents, o.priceMaxCents));

/** Il formato finché il gestore non ha scelto il campo, poi il campo. `format` è il testo del formato («Calcetto 7»). */
export const optionFieldLabel = (o: SearchOption, format: string): string => o.fieldName ?? format;

/** Stato della scheda in chat (come `optionState` del server); a ricerca chiusa senza disponibilità una scheda in attesa non lo è più. */
export function chatStateOf(o: SearchOption, searchStatus: SearchView["status"]): ChatResultState {
  const known: ChatResultState[] = ["available", "booked", "unavailable", "lost", "external", "pending", "declined"];
  const s = known.find((k) => k === o.state) ?? "unavailable";
  return s === "pending" && searchStatus === "NO_AVAILABILITY" ? "unavailable" : s;
}
