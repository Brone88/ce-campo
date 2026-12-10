/** Come si legge un'opzione di ricerca (SearchView): condiviso dalla pagina della ricerca e dalle schede della chat. */
import type { ChatResultState, SearchView } from "@cecampo/shared";
import type { CopyKey, CopyVars } from "../copy/it";
import { euro, priceRange, timeOf } from "./format";

/** Ricerca ancora attiva: solo allora un'opzione in attesa è davvero «in verifica». */
export const isActiveSearch = (status: SearchView["status"]): boolean => ACTIVE_SEARCH.has(status);

const ACTIVE_SEARCH = new Set<SearchView["status"]>(["SEARCHING", "OPTIONS_AVAILABLE"]);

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

/** Etichetta del contatto con la struttura («Messaggio inviato · in attesa di risposta»…); solo per un'opzione in attesa di una ricerca ancora attiva. */
export function optionProgressLabel(o: SearchOption, searchStatus: SearchView["status"], t: (key: CopyKey, vars?: CopyVars) => string): string | undefined {
  const p = o.progress;
  if (!p || o.state !== "pending" || !isActiveSearch(searchStatus)) return undefined;
  return t(`search.progress.contact.${p.step}`, { time: p.at ? timeOf(p.at) : "", n: p.attempt ?? "" });
}

/** Occhiello della card spenta di una struttura che non ha mai risposto, chiusa («Chiuso · Ferie») o occupata con un motivo («Non disponibile · Lavori al campo»); altrimenti `undefined` (vale quello dello stato). */
export function optionOutcomeLabel(o: SearchOption, t: (key: CopyKey, vars?: CopyVars) => string): string | undefined {
  // una ricerca nuova su un orario già occupato crea l'opzione «external»: il motivo lo legge anche chi cerca adesso
  if (o.state === "external") return o.unavailableReason ? t("result.status.unavailableReason", { reason: o.unavailableReason }) : undefined;
  if (o.state !== "unavailable") return undefined;
  if (o.outcome === "closed") return o.closedReason ? t("result.status.closedReason", { reason: o.closedReason }) : t("result.status.closed");
  if (o.unavailableReason) return t("result.status.unavailableReason", { reason: o.unavailableReason });
  return o.outcome === "noAnswer" ? t("result.status.noAnswer") : undefined;
}
