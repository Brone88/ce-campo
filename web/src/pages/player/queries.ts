import { queryOptions } from "@tanstack/react-query";
import { api } from "../../core/api";

/** Opzioni condivise da Home, Storico e campanella: stessa chiave, stessa funzione, stesso comportamento. Gli eventi SSE invalidano comunque. */
const STALE_MS = 30_000;

export const bookingsQuery = (enabled = true) =>
  queryOptions({ queryKey: ["bookings"], queryFn: async () => (await api.player.bookings()).bookings, staleTime: STALE_MS, enabled });

/** La conversazione la aspetta: un solo nuovo tentativo. */
export const activeSearchQuery = (enabled = true) =>
  queryOptions({ queryKey: ["search", "active"], queryFn: () => api.player.activeSearch(), staleTime: STALE_MS, retry: 1, enabled });

/** Piano del giocatore (prova, Free, Completo) e utilizzo di oggi: la chat lo invalida a fine turno. */
export const PLAN_KEY = ["me", "plan"] as const;
export const planQuery = (enabled = true) =>
  queryOptions({ queryKey: PLAN_KEY, queryFn: () => api.me.plan(), staleTime: STALE_MS, retry: 1, enabled });
