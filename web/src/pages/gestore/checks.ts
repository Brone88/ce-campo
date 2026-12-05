/** Letture delle verifiche del gestore. Le chiavi stanno sotto `GK.checks`: ogni invalidazione di `["gestore","checks"]` le raggiunge. */
import { useQuery } from "@tanstack/react-query";
import type { GestoreCheck } from "@cecampo/shared";
import { api, ApiError } from "../../core/api";
import { GK } from "./hooks";

/** Verifiche in attesa e quante sono in tutto (il server ferma l'elenco a 100; un server vecchio non manda `total`). */
export function useChecks() {
  return useQuery({
    queryKey: [...GK.checks, "pending"],
    queryFn: async () => {
      const r = await api.gestore.checks();
      return { checks: r.checks, total: r.total ?? r.checks.length };
    },
    // TanStack non ricarica in background da solo: così si recuperano eventi persi e si tolgono gli orari iniziati
    refetchInterval: 60_000,
  });
}

/** Una verifica in ogni stato; `null` se non esiste più. Un 404 non distingue «verifica sparita» da «endpoint assente» (il server vecchio risponde uguale): la si cerca nell'elenco in attesa. */
export function useCheck(id: string) {
  return useQuery({
    queryKey: [...GK.checks, "one", id],
    queryFn: async (): Promise<GestoreCheck | null> => {
      try {
        return (await api.gestore.check(id)).check;
      } catch (e) {
        // 404 (anche `not_found`) o corpo non JSON (SyntaxError): niente endpoint, o verifica sparita
        if (e instanceof SyntaxError || (e instanceof ApiError && e.status === 404)) return (await api.gestore.checks()).checks.find((c) => c.id === id) ?? null;
        throw e;
      }
    },
  });
}

/** Prenotazioni CeCampo nuove, non ancora lette nella campanella (Trello #119). La chiave sta sotto `GK.bookings`: `booking.committed`, `booking.updated` e `bookings.seen` la invalidano. Senza endpoint (server vecchio) vale 0. */
export function useNewBookings() {
  return useQuery({
    queryKey: [...GK.bookings, "unseen"],
    queryFn: async () => {
      try {
        return { total: (await api.gestore.bookingsUnseen()).total };
      } catch (e) {
        // 404 o corpo non JSON (SyntaxError): il server non ha ancora l'endpoint
        if (e instanceof SyntaxError || (e instanceof ApiError && e.status === 404)) return { total: 0 };
        throw e;
      }
    },
    // come le verifiche: si recuperano eventi persi e si tolgono le prenotazioni finite
    refetchInterval: 60_000,
  });
}

/** Richieste di spostamento del giocatore in attesa e quante sono in tutto (il server ferma l'elenco a 100). */
export function useMoveRequests() {
  return useQuery({
    queryKey: GK.moveRequests,
    queryFn: async () => {
      const r = await api.gestore.moveRequests();
      return { moveRequests: r.moveRequests, total: r.total };
    },
    // come le verifiche: si recuperano eventi persi e si tolgono le richieste scadute
    refetchInterval: 60_000,
  });
}
