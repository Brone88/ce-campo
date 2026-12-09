import { queryOptions, useQuery } from "@tanstack/react-query";
import type { ChatWidget, SearchView } from "@cecampo/shared";
import { api } from "../api";
import type { SearchOption } from "../searchOption";

export type Refs = Extract<ChatWidget, { type: "result_card" }>["refs"];

/** La ricerca di una scheda in chat: stessa chiave della pagina della ricerca, così la cache è una sola. */
export const liveSearchQuery = (searchId: string | undefined) =>
  queryOptions({
    queryKey: ["search", searchId ?? ""],
    queryFn: async () => (await api.player.search(searchId!)).search,
    enabled: Boolean(searchId),
    staleTime: 30_000,
    retry: false,
  });

/**
 * L'opzione viva di una scheda di ricerca in chat: stessa chiave e stessi dati della pagina della ricerca
 * (`["search", id]`), quindi la cache è condivisa e l'SSE (`search.updated`, `option.updated`, `booking.committed`) la rinfresca.
 * Senza `refs.searchId`, in caricamento, in errore (404, 403 del gestore, rete) o se la struttura non c'è più: `undefined`
 * e la scheda resta quella salvata.
 */
export function useLiveSearchOption(refs: Refs): { option: SearchOption; status: SearchView["status"] } | undefined {
  const searchId = refs?.searchId;
  const query = useQuery(liveSearchQuery(searchId));
  const s = query.data;
  if (!s) return undefined;
  const option = s.options.find((o) => o.structureId === refs?.structureId);
  return option ? { option, status: s.status } : undefined;
}
